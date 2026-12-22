<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use App\Services\TopsisService;

class TopsisController extends Controller
{
    public function result(Request $request)
    {
        $eventId = $request->query('event_id');

        if (!$eventId) {
            return redirect()->route('scan.event')->with('error', 'ID event tidak ditemukan.');
        }

        $event = DB::table('events')->where('id', $eventId)->first();

        if (!$event) {
            return redirect()->route('scan.event')->with('error', 'Event tidak ditemukan.');
        }

        $candidates = DB::table('candidates')
            ->where('event_id', $event->id)
            ->orderBy('number', 'asc')
            ->get();

        $useCategories = (int) $event->categories_enabled === 1;
        $categories = $useCategories
            ? DB::table('categories')->where('event_id', $event->id)->orderBy('created_at')->get()
            : collect();

        // Bobot suara dalam persen (default 30). Tanpa kategori, suara menjadi 100%.
        $voteWeight = $event->topsis_vote_weight !== null
            ? (float) $event->topsis_vote_weight
            : 30.0;
        $voteWeight = max(0.0, min(100.0, $voteWeight));

        if ($categories->isEmpty()) {
            $voteWeight = 100.0;
        }
        $categoryWeight = 100.0 - $voteWeight;

        // 'input' = bobot yang diisi saat membuat event, 'percent' = porsi akhir dari 100%
        $criteria = [[
            'key'     => 'votes',
            'label'   => 'Jumlah Suara',
            'input'   => $voteWeight,
            'percent' => $voteWeight,
            'benefit' => true,
        ]];

        $catInputSum = (float) $categories->sum('weight');

        foreach ($categories as $cat) {
            $input = (float) $cat->weight;
            $share = $catInputSum > 0 ? $input / $catInputSum : 1 / $categories->count();

            $criteria[] = [
                'key'     => 'cat_' . $cat->id,
                'label'   => 'Nilai: ' . $cat->name,
                'input'   => $input,
                'percent' => $share * $categoryWeight,
                'benefit' => true,
            ];
        }

        $totalPercent = array_sum(array_column($criteria, 'percent'));
        $weights = [];
        $benefit = [];

        foreach ($criteria as &$c) {
            $c['weight'] = $totalPercent > 0
                ? $c['percent'] / $totalPercent
                : 1.0 / count($criteria);
            $weights[] = $c['weight'];
            $benefit[] = $c['benefit'];
        }
        unset($c);

        $voteCounts = DB::table('votes')
            ->select('candidate_id', DB::raw('COUNT(*) as total'))
            ->where('event_id', $event->id)
            ->groupBy('candidate_id')
            ->pluck('total', 'candidate_id');

        $avgScores = [];
        if ($categories->isNotEmpty()) {
            $rows = DB::table('ratings as r')
                ->join('votes as v', 'v.id', '=', 'r.vote_id')
                ->where('v.event_id', $event->id)
                ->select(
                    'v.candidate_id',
                    'r.category_id',
                    DB::raw('AVG(r.score) as avg_score')
                )
                ->groupBy('v.candidate_id', 'r.category_id')
                ->get();

            foreach ($rows as $row) {
                $avgScores[$row->candidate_id][$row->category_id] = (float) $row->avg_score;
            }
        }

        $matrix = [];
        $candidateMeta = [];

        foreach ($candidates as $cand) {
            $row = [];
            foreach ($criteria as $c) {
                if ($c['key'] === 'votes') {
                    $row[] = (float) ($voteCounts[$cand->id] ?? 0);
                } else {
                    $catId = substr($c['key'], 4);
                    $row[] = $avgScores[$cand->id][$catId] ?? 0.0;
                }
            }
            $matrix[] = $row;

            $candidateMeta[] = [
                'id'            => $cand->id,
                'name'          => $cand->name,
                'number'        => $cand->number,
                'biodata'       => $cand->biodata,
                'photo_url'     => $cand->photo_url,
                'class_or_meta' => $cand->class_or_meta,
            ];
        }

        $result = TopsisService::calculate($matrix, $weights, $benefit);

        $rankings = [];

        for ($i = 0; $i < count($candidateMeta); $i++) {
            $rankings[] = [
                'candidate'  => $candidateMeta[$i],
                'values'     => $matrix[$i],
                'closeness'  => $result['closeness'][$i] ?? 0,
                'rank'       => $result['rank'][$i] ?? 0,
                'dPlus'      => $result['dPlus'][$i] ?? 0,
                'dMinus'     => $result['dMinus'][$i] ?? 0,
                'normalized' => $result['normalized'][$i] ?? [],
                'weighted'   => $result['weighted'][$i] ?? [],
            ];
        }

        usort($rankings, fn($a, $b) => $a['rank'] <=> $b['rank']);

        $winner = count($rankings) > 0 ? $rankings[0] : null;

        $startDate = \Carbon\Carbon::parse($event->start_date)->translatedFormat('d F Y');
        $endDate = \Carbon\Carbon::parse($event->end_date)->translatedFormat('d F Y');
        $dateRange = $startDate === $endDate ? $startDate : $startDate . ' - ' . $endDate;

        $totalVotes = DB::table('votes')->where('event_id', $event->id)->count();

        return view('event-topsis', [
            'event'          => $event,
            'criteria'       => $criteria,
            'rankings'       => $rankings,
            'winner'         => $winner,
            'idealPlus'      => $result['idealPlus'],
            'idealMinus'     => $result['idealMinus'],
            'dateRange'      => $dateRange,
            'totalVotes'     => $totalVotes,
            'voteWeight'     => $voteWeight,
            'categoryWeight' => $categoryWeight,
        ]);
    }
}